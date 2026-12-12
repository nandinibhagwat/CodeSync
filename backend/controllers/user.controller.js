const User=require("../models/User");
const jwt=require("jsonwebtoken");

const generateToken=(userid)=>{
    return jwt.sign({userId:userid},process.env.JWT_SECRET_KEY,{
        expiresIn:"7d",
    })
}
const isProd = process.env.NODE_ENV === "production";

const baseCookieOptions = {
    httpOnly: true,
    sameSite: isProd ? "None" : "Lax",
    secure: isProd,
};
const cookieOptions = { ...baseCookieOptions, maxAge: 7 * 24 * 60 * 60 * 1000 };

const isText = (...values) => values.every((value) => typeof value === "string" && value.trim());
const publicUser = (user) => ({ _id: user._id, username: user.username, email: user.email });
async function signup(req,res) {
    try {
        const {email,username,password}=req.body;

        if(!isText(email, username, password)){
            return res.status(400).json({ message: "All fields are required" });
        }

        if(password.length<6){
            return res.status(400).json({message:"Password must be atleast 6 characters"});
        }
        const emailRegex=/^[^\s@]+@[^\s@]+\.[^\s@]+$/;

        if(!emailRegex.test(email)){
            return res.status(400).json({message:"Invalid email format"});
        }

        const existingUser=await User.findOne({email});
        if(existingUser){
            return res.status(409).json({ message: "Email already exists" });
        }

        const newUser=await User.create({
            email,
            username,
            password
        });

        const token=generateToken(newUser._id);

        res.cookie("jwt", token, cookieOptions);

        res.status(201).json({success:true,user:publicUser(newUser)});

    } catch (error) {
        // Two signups can pass the check above at once; the unique index decides.
        if (error.code === 11000) {
            return res.status(409).json({ message: "Email already exists" });
        }
        console.error("Signup error:", error);
        res.status(500).json({ message: "Server error" });
    }
}

async function login(req,res){
    try {
        const {email,password}=req.body;

        if (!isText(email, password)) {
            return res.status(400).json({ message: "Email and password are required" });
        }

        const user=await User.findOne({email});
        if(!user){
            return res.status(401).json({ message: "Invalid email or password" });
        }

        const isPasswordCorrect=await user.matchPassword(password);
        if(!isPasswordCorrect){
            return res.status(401).json({ message: "Invalid email or password" });
        }

        const token=generateToken(user._id);

        res.cookie("jwt", token, cookieOptions);

        res.status(200).json({success:true,user:publicUser(user)})
    } catch (error) {
        console.log("Error in login controller",error);
        return res.status(500).json({ message: "Server error" });
    }
}

async function logout(req,res){
    // Browsers only clear a cookie when the attributes match the ones it was set with.
    res.clearCookie("jwt", baseCookieOptions);
    res.status(200).json({success:true,message:"Logout successful"})
}

module.exports={signup,login,logout};
