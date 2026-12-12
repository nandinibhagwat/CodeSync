const mongoose=require("mongoose");
const bcrypt = require("bcrypt"); 

const userSchema = new mongoose.Schema({
  email: {
    type: String,
    required: true,
    unique: true,           
  },
  username: {
    type: String,
    required: true,             
  },
  password: {
    type: String,
    required: true,
  },
}, { timestamps: true })  

userSchema.pre("save", async function () {
    if (!this.isModified("password")) return;
    this.password = await bcrypt.hash(this.password, 10);
});

userSchema.methods.matchPassword=async function (enteredPassword){

    const isPasswordCorrect=await bcrypt.compare(enteredPassword,this.password);
    return isPasswordCorrect;

}

const User=mongoose.model("User",userSchema);   


module.exports = User;